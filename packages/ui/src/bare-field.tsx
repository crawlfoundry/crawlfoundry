import type { ComponentProps } from 'react'

// Fields inside a frame that draws the line, the symbol and the focus itself, such as the
// search of a window. They bring no look of their own.
export function BareInput(props: ComponentProps<'input'>) {
  return <input autoComplete="off" {...props} />
}

export function BareArea(props: ComponentProps<'textarea'>) {
  return <textarea {...props} />
}
