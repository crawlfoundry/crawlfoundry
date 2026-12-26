import { useId, type ReactNode } from 'react'

// Some choices side by side with what each of them includes. A whole column is one radio
// button, so the comparison and the choice are the same thing.
export function ChoiceTable<T extends string>({
  label,
  value,
  options,
  rows,
  change,
}: {
  label: string
  value: T
  options: { value: T; label: string; disabled?: boolean }[]
  rows: { id: string; label: string; cells: ReactNode[] }[]
  change: (value: T) => void
}) {
  const id = useId()
  const state = (option: (typeof options)[number]) => ({
    'data-on': option.value === value || undefined,
    'data-off': option.disabled || undefined,
  })
  return (
    <div role="radiogroup" aria-label={label}>
      <table className="choice-table">
        <thead>
          <tr>
            <td />
            {options.map((option) => (
              <th key={option.value} scope="col" {...state(option)}>
                <label>
                  <input
                    id={id + option.value}
                    type="radio"
                    name={id}
                    checked={option.value === value}
                    disabled={option.disabled}
                    onChange={() => change(option.value)}
                  />
                  {option.label}
                </label>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <th scope="row">{row.label}</th>
              {options.map((option, i) => (
                <td key={option.value} {...state(option)}>
                  {row.cells[i]}
                  {/* Empty, so the name of the choice stays its own label. */}
                  {option.value !== value && !option.disabled && <label htmlFor={id + option.value} />}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
