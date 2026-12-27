// On or off at once, without a button to save. A switch for several things can also be in
// the middle: some of them are on.
export function Switch({
  id,
  on,
  change,
  disabled,
  title,
  label,
  inherited = false,
}: {
  // Names the <label> it belongs to, unless it brings a label of its own.
  id?: string
  on: boolean | 'mixed'
  change: () => void
  disabled?: boolean
  title?: string | undefined
  label?: string
  // A level above decides, so the switch only shows it until somebody makes an exception.
  inherited?: boolean
}) {
  return (
    <button
      type="button"
      role={on === 'mixed' ? 'checkbox' : 'switch'}
      className="switch"
      id={id}
      aria-label={label}
      aria-checked={on}
      data-inherited={inherited || undefined}
      disabled={disabled}
      title={title}
      onClick={change}
    >
      <i />
    </button>
  )
}
