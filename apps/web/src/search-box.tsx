import { useEffect, useState } from 'react'
import { Field } from '@crawlfoundry/ui'

// A search that filters after a short pause. stored: the text the address holds.
export function SearchBox({
  label,
  stored,
  change,
}: {
  label: string
  stored: string
  change: (text: string | undefined) => void
}) {
  const [text, type] = useState({ from: stored, value: stored })
  const value = text.from === stored ? text.value : stored
  useEffect(() => {
    if (value.trim() === stored) return
    const timer = setTimeout(() => {
      // From here on the text belongs to the address, so lifting the filter empties the field.
      type({ from: value.trim(), value })
      change(value.trim() || undefined)
    }, 300)
    return () => clearTimeout(timer)
  })
  return (
    <Field
      type="search"
      label={label}
      value={value}
      maxLength={200}
      change={(next) => type({ from: stored, value: next })}
    />
  )
}
