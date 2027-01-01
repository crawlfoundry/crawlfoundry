import { useId } from 'react'
import { menuPopover } from './menu-popover.ts'
import { Button, Icon } from './primitives.tsx'

export type CompareOption<T extends string = string> = {
  value: T
  label: string
  // One short line below the name. For a blocked entry it says why or from when.
  hint: string
  blocked?: boolean
}
export type Compare<T extends string = string> = {
  label: string
  value: T
  // The whole state in words, "Comparison: previous year". The button never shows it as text, so
  // nothing beside it moves.
  state: string
  // Whether figures are compared at all.
  on: boolean
  options: CompareOption<T>[]
  // A method, so that a page may pass a menu of its own values.
  change(this: void, value: T): void
  // The menu is opened: time to ask what it can offer.
  opened?: () => void
  // Nothing to compare in this view. The icon keeps its place, so the head stands still.
  idle?: boolean
}

// What the figures of a page compare with, one icon of a fixed width beside the period.
export function CompareMenu<T extends string>({ compare }: { compare: Compare<T> }) {
  const id = useId()
  const { label, value, state, on, options, change, opened, idle } = compare
  return (
    <>
      <Button
        className="icon-only period-compare"
        style={idle ? { visibility: 'hidden' } : undefined}
        icon="compare"
        data-on={on}
        aria-label={state}
        aria-haspopup="menu"
        title={state}
        popoverTarget={id}
        onClick={opened}
      />
      <div {...menuPopover} id={id} aria-label={label} className="ac-menu compare-menu">
        {options.map((option) => (
          <Button
            key={option.value}
            variant="ghost"
            role="menuitemradio"
            aria-checked={option.value === value}
            disabled={option.blocked}
            popoverTarget={id}
            popoverTargetAction="hide"
            onClick={() => {
              if (option.value !== value) change(option.value)
            }}
          >
            <span className="compare-mark">{option.value === value && <Icon name="check" />}</span>
            <span className="compare-name">
              {option.label}
              <small>{option.hint}</small>
            </span>
          </Button>
        ))}
      </div>
    </>
  )
}
