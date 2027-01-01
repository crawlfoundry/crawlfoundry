import { useState } from 'react'
import { usePage } from './context.ts'
import { textsFor } from './text-drafts.ts'

export function useTexts() {
  const { data, site } = usePage()
  return textsFor(data.identity.subject, site)
}

export function useTextDraft(kind: 'task' | 'instruction', target: string, first = '') {
  const field = useTexts().field(kind, target)
  const [text, set] = useState(() => field.read() ?? first)
  function change(value: string) {
    field.write(value)
    set(value)
  }
  return [text, change, field.clear] as const
}
