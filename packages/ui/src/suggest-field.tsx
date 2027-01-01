import { useEffect, useId, useState, type ReactNode } from 'react'
import { Icon, type SymbolName } from './primitives.tsx'

// Texts repeat for things such as towns. These bring an id and what tells them apart.
export type Suggestion = {
  id: string
  label: string
  detail?: string
  // Entries of one group follow each other under its name.
  group?: string
  // Whether it is already chosen, in a list that shows this.
  chosen?: boolean
}

// A search field with a list of suggestions below it (ARIA combobox). Arrow keys
// move through the list, Enter takes the highlighted one, Escape closes it. Enter
// without a highlighted entry submits the surrounding form as usual.
export function SuggestField({
  label,
  value,
  change,
  suggestions,
  pick,
  placeholder,
  note,
  maxLength = 400,
  describedBy,
  invalid,
  disabled = false,
  icon = 'search',
  inline = false,
  always = false,
}: {
  label: string
  value: string
  change: (value: string) => void
  suggestions: readonly (string | Suggestion)[]
  // Receives the text, or the id of an entry that has one.
  pick: (value: string) => void
  placeholder?: string
  // One line above the list, for example who receives the typed text.
  note?: ReactNode
  maxLength?: number | null
  describedBy?: string
  invalid?: boolean
  disabled?: boolean
  icon?: SymbolName
  // In a dialog the list takes its own space instead of covering what follows.
  inline?: boolean
  // The list is what one came for, such as in a popover: it stays, the field only narrows it
  // and Enter takes the first entry that is left.
  always?: boolean
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(-1)
  const shown = (always || (open && (suggestions.length > 0 || note))) && !disabled
  useEffect(() => {
    if (active >= 0) document.getElementById(id + '-' + active)?.scrollIntoView({ block: 'nearest' })
  }, [id, active])
  const choose = (index: number) => {
    const item = suggestions[index]
    if (item === undefined) return
    setOpen(false)
    if (!always) setActive(-1)
    pick(typeof item === 'string' ? item : item.id)
  }
  const entry = (item: string | Suggestion, index: number) => (
    <li
      key={typeof item === 'string' ? item : item.id}
      id={id + '-' + index}
      role="option"
      aria-selected={index === active}
      aria-checked={typeof item === 'string' ? undefined : item.chosen}
      // Keeps the focus in the field so the click lands before the blur.
      onPointerDown={(event) => event.preventDefault()}
      onClick={() => choose(index)}
    >
      <Icon name={icon} />
      <bdi>{typeof item === 'string' ? item : item.label}</bdi>
      {typeof item !== 'string' && item.detail && (
        <>
          {/* The space keeps both apart in the name a screen reader says. */}{' '}
          <span className="sub">{item.detail}</span>
        </>
      )}
    </li>
  )
  const groups = Map.groupBy(
    suggestions.map((item, index) => ({ item, index })),
    ({ item }) => (typeof item === 'string' ? undefined : item.group),
  )
  return (
    <div className={'suggest-field' + (inline ? ' inline' : '')}>
      <label className="field search">
        <span className="sr">{label}</span>
        <Icon name="search" />
        <input
          type="search"
          data-entry={always ? undefined : ''}
          role="combobox"
          aria-expanded={!!shown}
          aria-controls={id}
          aria-autocomplete="list"
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          aria-activedescendant={shown && active >= 0 ? id + '-' + active : undefined}
          autoComplete="off"
          maxLength={maxLength ?? undefined}
          disabled={disabled}
          value={value}
          placeholder={placeholder ?? label}
          onChange={(event) => {
            change(event.currentTarget.value)
            setOpen(true)
            setActive(always && event.currentTarget.value.trim() ? 0 : -1)
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              if (!suggestions.length) return
              event.preventDefault()
              setOpen(true)
              const step = event.key === 'ArrowDown' ? 1 : -1
              // -1 is the typed text itself, between the last and the first entry.
              setActive((index) => {
                const next = index + step
                return next >= suggestions.length ? -1 : next < -1 ? suggestions.length - 1 : next
              })
            } else if (event.key === 'Enter' && shown && (always || active >= 0)) {
              event.preventDefault()
              choose(active)
            } else if (event.key === 'Escape' && shown && !always) {
              event.preventDefault()
              event.stopPropagation()
              setOpen(false)
              setActive(-1)
            }
          }}
        />
      </label>
      {shown && (
        <div className="suggest-list">
          {note && <div className="suggest-note">{note}</div>}
          {groups.has(undefined) || !groups.size ? (
            <ul id={id} role="listbox" aria-label={label}>
              {suggestions.map(entry)}
            </ul>
          ) : (
            <div id={id} role="listbox" aria-label={label}>
              {[...groups].map(([name, items]) => (
                <ul key={name} role="group" aria-label={name}>
                  <li role="presentation" className="suggest-group">
                    {name}
                  </li>
                  {items.map(({ item, index }) => entry(item, index))}
                </ul>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
