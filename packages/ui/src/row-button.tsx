import type { ButtonHTMLAttributes } from 'react'

// A whole row or cell as one target. It brings no look of its own, the list around it does.
export function RowButton(props: ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" {...props} />
}
