import { Icon } from './primitives.tsx'

// Several entries in one line, separated by commas. A pasted column of a spreadsheet keeps its
// entries apart, which a plain line would run together.
export function ListField({
  label,
  placeholder,
  value,
  change,
  disabled = false,
}: {
  label: string
  placeholder: string
  value: string
  change: (value: string) => void
  disabled?: boolean
}) {
  return (
    <label className="field search">
      <span className="sr">{label}</span>
      <Icon name="search" />
      <input
        type="search"
        data-entry=""
        autoComplete="off"
        maxLength={60000}
        disabled={disabled}
        value={value}
        placeholder={placeholder}
        onChange={(event) => change(event.currentTarget.value)}
        onPaste={(event) => {
          const text = event.clipboardData.getData('text')
          if (!/[\r\n\t]/.test(text)) return
          event.preventDefault()
          const { selectionStart: from, selectionEnd: to } = event.currentTarget
          const entries = text.split(/[\r\n\t]+/).filter((entry) => entry.trim())
          change(
            value.slice(0, from ?? value.length) + entries.join(', ') + value.slice(to ?? value.length),
          )
        }}
      />
    </label>
  )
}
